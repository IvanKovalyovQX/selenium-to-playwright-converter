package com.shop.tests;

import com.shop.pages.HomePage;
import com.shop.pages.LoginPage;
import com.shop.support.BaseTest;
import org.openqa.selenium.By;
import org.openqa.selenium.JavascriptExecutor;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.Select;
import org.testng.Assert;
import org.testng.annotations.BeforeMethod;
import org.testng.annotations.Test;

public class LoginTest extends BaseTest {
    private LoginPage loginPage;

    @BeforeMethod
    public void openLogin() {
        loginPage = new LoginPage(driver);
        loginPage.open();
    }

    @Test
    public void validLoginShowsWelcome() {
        HomePage home = loginPage.loginAs("standard_user", "secret_sauce");
        Assert.assertEquals(home.welcomeText(), "Welcome, standard_user");
        Assert.assertEquals(driver.getTitle(), "Shop - Home");
        home.logout();
    }

    @Test
    public void wrongPasswordShowsError() {
        loginPage.loginAs("standard_user", "wrong");
        Assert.assertEquals(loginPage.getError(), "Invalid credentials");
        Assert.assertTrue(driver.getCurrentUrl().contains("/login"));
    }

    @Test
    public void registerNewUser() throws InterruptedException {
        String email = "qa+" + System.currentTimeMillis() + "@example.com";
        driver.get("https://shop.example.com/register");
        WebElement emailField = driver.findElement(By.id("email"));
        emailField.sendKeys(email);
        new Select(driver.findElement(By.id("country"))).selectByVisibleText("Germany");
        driver.findElement(By.id("terms")).click();
        Thread.sleep(2000);
        if (driver.findElements(By.id("newsletter")).size() > 0) {
            driver.findElement(By.id("newsletter")).click();
        }
        ((JavascriptExecutor) driver).executeScript("window.scrollTo(0, document.body.scrollHeight)");
        driver.findElement(By.id("register")).click();
        TestUtils.takeScreenshot(driver, "after-register");
        Assert.assertEquals(driver.findElement(By.cssSelector(".account-email")).getText(), email);
    }
}
