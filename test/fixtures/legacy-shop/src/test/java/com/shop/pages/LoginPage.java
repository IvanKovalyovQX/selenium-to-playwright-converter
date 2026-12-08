package com.shop.pages;

import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.FindBy;
import org.openqa.selenium.support.PageFactory;

public class LoginPage {
    private final WebDriver driver;

    @FindBy(id = "username")
    private WebElement usernameInput;

    @FindBy(css = "input[name='password']")
    private WebElement passwordInput;

    @FindBy(xpath = "//button[text()='Sign in']")
    private WebElement signInButton;

    @FindBy(css = ".alert-error")
    private WebElement errorBanner;

    public LoginPage(WebDriver driver) {
        this.driver = driver;
        PageFactory.initElements(driver, this);
    }

    public void open() {
        driver.get("https://shop.example.com/login");
    }

    public HomePage loginAs(String user, String password) {
        usernameInput.clear();
        usernameInput.sendKeys(user);
        passwordInput.sendKeys(password);
        signInButton.click();
        return new HomePage(driver);
    }

    public String getError() {
        return errorBanner.getText();
    }
}
