package com.shop.pages;

import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;

public class HomePage {
    private final WebDriver driver;
    private final By welcomeMessage = By.cssSelector("[data-testid='welcome']");
    private final By logoutLink = By.linkText("Log out");

    public HomePage(WebDriver driver) {
        this.driver = driver;
    }

    public String welcomeText() {
        return driver.findElement(welcomeMessage).getText();
    }

    public void logout() {
        driver.findElement(logoutLink).click();
    }
}
